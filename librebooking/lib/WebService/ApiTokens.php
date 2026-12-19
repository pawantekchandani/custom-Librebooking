<?php

/**
 * Baithak: long-lived API tokens (like personal access tokens).
 *
 * A client sends the token in the header "X-Api-Token: bk_..." (or "Authorization: Bearer bk_...")
 * instead of the session headers. The token acts as the user who created it.
 * A token never expires unless it has an expiry date, and it stops working when revoked.
 * Only a SHA-256 hash of the token is stored. Every request made with a token is logged.
 */
class ApiTokens
{
    public const PREFIX = 'bk_';
    private const LOG_SUMMARY_MAX = 250;

    /** The token used for the current request, set after a token is matched. */
    public static ?array $current = null;

    private static bool $tablesReady = false;

    /** Creates the two tables on first use, so no separate migration step is needed. */
    public static function EnsureTables(): void
    {
        if (self::$tablesReady) {
            return;
        }
        $db = ServiceLocator::GetDatabase();
        $db->Execute(new AdHocCommand('CREATE TABLE IF NOT EXISTS `baithak_api_tokens` (
            `token_id` INT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
            `user_id` MEDIUMINT UNSIGNED NOT NULL,
            `name` VARCHAR(100) NOT NULL,
            `token_hash` CHAR(64) NOT NULL UNIQUE,
            `token_hint` VARCHAR(16) NOT NULL,
            `created_at` DATETIME NOT NULL,
            `expires_at` DATETIME NULL,
            `last_used_at` DATETIME NULL,
            `use_count` INT UNSIGNED NOT NULL DEFAULT 0,
            `revoked_at` DATETIME NULL,
            `revoked_by` MEDIUMINT UNSIGNED NULL,
            KEY `idx_user` (`user_id`)
        ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci'));
        $db->Execute(new AdHocCommand('CREATE TABLE IF NOT EXISTS `baithak_api_token_log` (
            `log_id` BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
            `token_id` INT UNSIGNED NOT NULL,
            `at` DATETIME NOT NULL,
            `method` VARCHAR(8) NOT NULL,
            `path` VARCHAR(255) NOT NULL,
            `status` SMALLINT UNSIGNED NOT NULL,
            `ip` VARCHAR(45) NOT NULL,
            `summary` VARCHAR(255) NOT NULL DEFAULT \'\',
            KEY `idx_token` (`token_id`, `log_id`)
        ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci'));
        self::$tablesReady = true;
    }

    /** The raw token sent with this request, or null when none was sent. */
    public static function FromRequest(IRestServer $server): ?string
    {
        $token = trim((string)$server->GetHeader('X-Api-Token'));
        if ($token === '') {
            $auth = (string)($server->GetHeader('Authorization') ?: ($_SERVER['HTTP_AUTHORIZATION'] ?? $_SERVER['REDIRECT_HTTP_AUTHORIZATION'] ?? ''));
            if ($auth === '' && function_exists('getallheaders')) {
                // Some servers hide the Authorization header from $_SERVER.
                $auth = (string)(array_change_key_case(getallheaders())['authorization'] ?? '');
            }
            if (stripos($auth, 'Bearer ') === 0) {
                $token = trim(substr($auth, 7));
            }
        }
        return str_starts_with($token, self::PREFIX) ? $token : null;
    }

    private static function cmd(string $sql, array $params = []): AdHocCommand
    {
        $c = new AdHocCommand($sql);
        foreach ($params as $name => $value) {
            $c->AddParameter(new Parameter($name, $value));
        }
        return $c;
    }

    private static function rows(string $sql, array $params = []): array
    {
        $reader = ServiceLocator::GetDatabase()->Query(self::cmd($sql, $params));
        $out = [];
        while ($row = $reader->GetRow()) {
            $out[] = $row;
        }
        $reader->Free();
        return $out;
    }

    private static function nowUtc(): string
    {
        return gmdate('Y-m-d H:i:s');
    }

    /**
     * Looks up a raw token. Returns the token row with the owner's username and a 'problem'
     * ('' when the token can be used, else 'revoked', 'expired' or 'inactive user'), or null when unknown.
     */
    public static function Find(string $raw): ?array
    {
        self::EnsureTables();
        $rows = self::rows(
            'SELECT t.*, u.username, u.status_id FROM `baithak_api_tokens` t JOIN `users` u ON u.user_id = t.user_id WHERE t.token_hash = @hash',
            ['@hash' => hash('sha256', $raw)]
        );
        if (!$rows) {
            return null;
        }
        $t = $rows[0];
        $t['problem'] = $t['revoked_at'] ? 'revoked'
            : (($t['expires_at'] && $t['expires_at'] <= self::nowUtc()) ? 'expired'
            : ((int)$t['status_id'] !== AccountStatus::ACTIVE ? 'inactive user' : ''));
        return $t;
    }

    /** Marks the token as used now. */
    public static function Touch(int $tokenId): void
    {
        ServiceLocator::GetDatabase()->Execute(self::cmd(
            'UPDATE `baithak_api_tokens` SET `last_used_at` = @now, `use_count` = `use_count` + 1 WHERE `token_id` = @id',
            ['@now' => self::nowUtc(), '@id' => $tokenId]
        ));
    }

    /** Writes one log line for the request made with the current token. Called after the response is built. */
    public static function LogRequest(int $status, string $responseBody): void
    {
        if (self::$current === null) {
            return;
        }
        $summary = [];
        if (self::$current['problem'] ?? '') {
            $summary[] = 'Refused: token ' . self::$current['problem'];
        }
        $request = json_decode((string)file_get_contents('php://input'), true);
        if (is_array($request) && !empty($request['title'])) {
            $summary[] = (string)$request['title'];
        }
        $response = json_decode($responseBody, true);
        if (is_array($response)) {
            if (!empty($response['referenceNumber'])) {
                $summary[] = 'ref ' . $response['referenceNumber'];
            } elseif (isset($response['reservations']) && is_array($response['reservations'])) {
                $summary[] = count($response['reservations']) . ' bookings returned';
            } elseif (!empty($response['errors']) && is_array($response['errors'])) {
                $summary[] = 'Errors: ' . implode('; ', array_map('strval', $response['errors']));
            }
        }
        $uri = (string)($_SERVER['REQUEST_URI'] ?? '');
        $path = preg_replace('#^.*?/Services/index\.php#', '', $uri) ?: $uri;
        ServiceLocator::GetDatabase()->Execute(self::cmd(
            'INSERT INTO `baithak_api_token_log` (`token_id`, `at`, `method`, `path`, `status`, `ip`, `summary`) VALUES (@id, @at, @method, @path, @status, @ip, @summary)',
            [
                '@id' => (int)self::$current['token_id'],
                '@at' => self::nowUtc(),
                '@method' => substr((string)($_SERVER['REQUEST_METHOD'] ?? ''), 0, 8),
                '@path' => mb_substr(urldecode($path), 0, 255),
                '@status' => $status,
                '@ip' => substr((string)($_SERVER['REMOTE_ADDR'] ?? ''), 0, 45),
                '@summary' => mb_substr(implode(' · ', $summary), 0, self::LOG_SUMMARY_MAX),
            ]
        ));
    }

    /** Creates a token for a user. Returns the stored row and the raw token, which is shown only once. */
    public static function Create(int $userId, string $name, ?string $expiresUtc): array
    {
        self::EnsureTables();
        $raw = self::PREFIX . bin2hex(random_bytes(24));
        $id = ServiceLocator::GetDatabase()->ExecuteInsert(self::cmd(
            'INSERT INTO `baithak_api_tokens` (`user_id`, `name`, `token_hash`, `token_hint`, `created_at`, `expires_at`) VALUES (@user, @name, @hash, @hint, @now, @expires)',
            ['@user' => $userId, '@name' => $name, '@hash' => hash('sha256', $raw), '@hint' => substr($raw, 0, 7) . '…' . substr($raw, -4), '@now' => self::nowUtc(), '@expires' => $expiresUtc]
        ));
        return [self::One((int)$id), $raw];
    }

    /** All tokens, newest first, with the owner's name. */
    public static function All(): array
    {
        self::EnsureTables();
        return array_map([self::class, 'Shape'], self::rows(
            'SELECT t.*, CONCAT(u.fname, \' \', u.lname) AS owner_name, CONCAT(r.fname, \' \', r.lname) AS revoked_by_name
             FROM `baithak_api_tokens` t JOIN `users` u ON u.user_id = t.user_id LEFT JOIN `users` r ON r.user_id = t.revoked_by
             ORDER BY t.token_id DESC'
        ));
    }

    public static function One(int $tokenId): ?array
    {
        foreach (self::All() as $t) {
            if ($t['id'] === $tokenId) {
                return $t;
            }
        }
        return null;
    }

    public static function Revoke(int $tokenId, int $byUserId): bool
    {
        self::EnsureTables();
        return ServiceLocator::GetDatabase()->ExecuteAffectedRows(self::cmd(
            'UPDATE `baithak_api_tokens` SET `revoked_at` = @now, `revoked_by` = @by WHERE `token_id` = @id AND `revoked_at` IS NULL',
            ['@now' => self::nowUtc(), '@by' => $byUserId, '@id' => $tokenId]
        )) > 0;
    }

    /** The newest log lines for a token. */
    public static function Log(int $tokenId, int $limit = 300): array
    {
        self::EnsureTables();
        return array_map(fn ($r) => [
            'at' => self::iso($r['at']),
            'method' => $r['method'],
            'path' => $r['path'],
            'status' => (int)$r['status'],
            'ip' => $r['ip'],
            'summary' => $r['summary'],
        ], self::rows(
            'SELECT * FROM `baithak_api_token_log` WHERE `token_id` = @id ORDER BY `log_id` DESC LIMIT ' . max(1, min(1000, $limit)),
            ['@id' => $tokenId]
        ));
    }

    private static function iso(?string $utc): ?string
    {
        return $utc ? str_replace(' ', 'T', $utc) . 'Z' : null;
    }

    private static function Shape(array $r): array
    {
        $expired = $r['expires_at'] && $r['expires_at'] <= self::nowUtc();
        return [
            'id' => (int)$r['token_id'],
            'name' => $r['name'],
            'hint' => $r['token_hint'],
            'ownerId' => (int)$r['user_id'],
            'ownerName' => trim($r['owner_name']),
            'createdAt' => self::iso($r['created_at']),
            'expiresAt' => self::iso($r['expires_at']),
            'lastUsedAt' => self::iso($r['last_used_at']),
            'useCount' => (int)$r['use_count'],
            'revokedAt' => self::iso($r['revoked_at']),
            'revokedBy' => $r['revoked_by_name'] ? trim($r['revoked_by_name']) : null,
            'status' => $r['revoked_at'] ? 'revoked' : ($expired ? 'expired' : 'active'),
        ];
    }
}

class ApiTokensResponse extends RestResponse
{
    public function __construct(public array $tokens = [], public ?array $token = null, public ?string $secret = null, public array $log = [])
    {
    }
}

/**
 * Endpoints to manage tokens, for application administrators (Baithak admin and owners).
 * They need a normal sign-in session: a request made with an API token cannot manage tokens.
 */
class ApiTokensWebService
{
    public function __construct(private readonly IRestServer $server)
    {
    }

    private function allowed(): bool
    {
        if (ApiTokens::$current !== null) {
            $this->server->WriteResponse(new FailedResponse(['API tokens cannot be managed with an API token. Sign in instead.']), RestResponse::FORBIDDEN_CODE);
            return false;
        }
        return true;
    }

    public function GetAll()
    {
        if ($this->allowed()) {
            $this->server->WriteResponse(new ApiTokensResponse(tokens: ApiTokens::All()));
        }
    }

    public function Create()
    {
        if (!$this->allowed()) {
            return;
        }
        $request = $this->server->GetRequest();
        $name = trim((string)($request->name ?? ''));
        $expires = trim((string)($request->expiresOn ?? ''));
        $errors = [];
        if ($name === '' || mb_strlen($name) > 100) {
            $errors[] = 'Give the token a name of 1 to 100 characters.';
        }
        $expiresUtc = null;
        if ($expires !== '') {
            // The token works until the end of the chosen day in India time.
            $d = DateTime::createFromFormat('!Y-m-d H:i:s', $expires . ' 23:59:59', new DateTimeZone('Asia/Kolkata'));
            if (!$d || $d->format('Y-m-d') !== $expires) {
                $errors[] = 'The expiry date must be a date like 2027-03-31.';
            } elseif ($d->getTimestamp() <= time()) {
                $errors[] = 'The expiry date must be today or later.';
            } else {
                $expiresUtc = $d->setTimezone(new DateTimeZone('UTC'))->format('Y-m-d H:i:s');
            }
        }
        if ($errors) {
            $this->server->WriteResponse(new FailedResponse($errors), RestResponse::BAD_REQUEST_CODE);
            return;
        }
        [$token, $secret] = ApiTokens::Create((int)$this->server->GetSession()->UserId, $name, $expiresUtc);
        $this->server->WriteResponse(new ApiTokensResponse(token: $token, secret: $secret), RestResponse::CREATED_CODE);
    }

    public function Revoke($tokenId)
    {
        if (!$this->allowed()) {
            return;
        }
        if (!ApiTokens::Revoke((int)$tokenId, (int)$this->server->GetSession()->UserId)) {
            $this->server->WriteResponse(new FailedResponse(['This token does not exist or is already revoked.']), RestResponse::NOT_FOUND_CODE);
            return;
        }
        $this->server->WriteResponse(new ApiTokensResponse(token: ApiTokens::One((int)$tokenId)));
    }

    public function GetLog($tokenId)
    {
        if (!$this->allowed()) {
            return;
        }
        $token = ApiTokens::One((int)$tokenId);
        if ($token === null) {
            $this->server->WriteResponse(new FailedResponse(['This token does not exist.']), RestResponse::NOT_FOUND_CODE);
            return;
        }
        $this->server->WriteResponse(new ApiTokensResponse(token: $token, log: ApiTokens::Log((int)$tokenId)));
    }
}
