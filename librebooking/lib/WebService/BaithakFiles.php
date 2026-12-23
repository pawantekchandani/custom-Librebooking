<?php

/**
 * Baithak: files attached to a booking (quotation, ID proof, menu, photos).
 * Files are stored on disk in baithak-files/ (closed to the browser by .htaccess) and listed in the
 * baithak_files table, keyed by the booking's reference number.
 * Every signed-in user can add and open files. Only the admin can delete a file.
 */
class BaithakFiles
{
    public const MAX_BYTES = 10 * 1024 * 1024;
    public const EXTENSIONS = ['pdf', 'jpg', 'jpeg', 'png', 'webp', 'heic', 'doc', 'docx', 'xls', 'xlsx', 'txt'];
    private const MIME = [
        'pdf' => 'application/pdf', 'jpg' => 'image/jpeg', 'jpeg' => 'image/jpeg', 'png' => 'image/png',
        'webp' => 'image/webp', 'heic' => 'image/heic', 'txt' => 'text/plain',
        'doc' => 'application/msword', 'docx' => 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
        'xls' => 'application/vnd.ms-excel', 'xlsx' => 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    ];

    private static function Dir(): string
    {
        $dir = ROOT_DIR . 'baithak-files';
        if (!is_dir($dir)) {
            mkdir($dir, 0750, true);
            file_put_contents($dir . '/.htaccess', "Require all denied\n");
        }
        return $dir;
    }

    private static function EnsureTable(): void
    {
        ServiceLocator::GetDatabase()->Execute(new AdHocCommand(
            'CREATE TABLE IF NOT EXISTS `baithak_files` (
                `file_id` INT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
                `reference_number` VARCHAR(50) NOT NULL,
                `file_name` VARCHAR(255) NOT NULL,
                `extension` VARCHAR(10) NOT NULL,
                `size` INT UNSIGNED NOT NULL,
                `stored_name` CHAR(64) NOT NULL,
                `uploaded_by` VARCHAR(100) NOT NULL,
                `uploaded_at` DATETIME NOT NULL,
                KEY `reference_number` (`reference_number`)
            ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4'
        ));
    }

    private static function Rows(string $sql, array $params): array
    {
        self::EnsureTable();
        $c = new AdHocCommand($sql);
        foreach ($params as $k => $v) {
            $c->AddParameter(new Parameter($k, $v));
        }
        $reader = ServiceLocator::GetDatabase()->Query($c);
        $out = [];
        while ($row = $reader->GetRow()) {
            $out[] = $row;
        }
        $reader->Free();
        return $out;
    }

    public static function BookingExists(string $ref): bool
    {
        $c = new AdHocCommand('SELECT 1 FROM `reservation_instances` WHERE `reference_number` = @ref LIMIT 1');
        $c->AddParameter(new Parameter('@ref', $ref));
        $reader = ServiceLocator::GetDatabase()->Query($c);
        $found = (bool)$reader->GetRow();
        $reader->Free();
        return $found;
    }

    public static function ListFor(string $ref): array
    {
        $rows = self::Rows('SELECT `file_id`, `file_name`, `extension`, `size`, `uploaded_by`, `uploaded_at` FROM `baithak_files` WHERE `reference_number` = @ref ORDER BY `file_id`', ['@ref' => $ref]);
        return array_map(fn($r) => [
            'id' => (int)$r['file_id'], 'name' => $r['file_name'], 'extension' => $r['extension'], 'size' => (int)$r['size'],
            'uploadedBy' => $r['uploaded_by'], 'uploadedAt' => $r['uploaded_at'],
        ], $rows);
    }

    /** The files of a booking with their place on disk, in upload order. */
    public static function Attached(string $ref): array
    {
        $rows = self::Rows('SELECT `file_id`, `file_name`, `extension`, `stored_name` FROM `baithak_files` WHERE `reference_number` = @ref ORDER BY `file_id`', ['@ref' => $ref]);
        return array_map(fn($r) => [
            'id' => (int)$r['file_id'], 'name' => $r['file_name'], 'extension' => $r['extension'],
            'mime' => self::MIME[$r['extension']] ?? 'application/octet-stream', 'path' => self::Dir() . '/' . $r['stored_name'],
        ], $rows);
    }

    /** @return string[] the booking IDs that have files, without the cancelled bookings */
    public static function BookingsWithFiles(): array
    {
        return array_column(self::Rows('SELECT DISTINCT f.reference_number FROM `baithak_files` f JOIN `reservation_instances` i ON i.reference_number = f.reference_number JOIN `reservation_series` s ON s.series_id = i.series_id WHERE s.status_id IN (1, 3)', []), 'reference_number');
    }

    public static function Find(string $ref, int $fileId): ?array
    {
        return self::Rows('SELECT * FROM `baithak_files` WHERE `reference_number` = @ref AND `file_id` = @id', ['@ref' => $ref, '@id' => $fileId])[0] ?? null;
    }

    /** Saves one file. Returns an error text, or null when saved. */
    public static function Add(string $ref, string $name, string|false $bytes, string $by): ?string
    {
        $name = trim(preg_replace('/[\x00-\x1f\/\\\\]+/', ' ', $name));
        $ext = strtolower(pathinfo($name, PATHINFO_EXTENSION));
        if ($name === '' || mb_strlen($name) > 200) {
            return 'The file name must be 1 to 200 characters.';
        }
        if (!in_array($ext, self::EXTENSIONS, true)) {
            return 'This file type is not allowed. Allowed: ' . implode(', ', self::EXTENSIONS) . '.';
        }
        if ($bytes === false || $bytes === '') {
            return 'The file is empty or could not be read.';
        }
        if (strlen($bytes) > self::MAX_BYTES) {
            return 'A file can be at most 10 MB.';
        }
        $stored = bin2hex(random_bytes(32));
        if (file_put_contents(self::Dir() . '/' . $stored, $bytes) === false) {
            return 'The file could not be saved on the server.';
        }
        self::EnsureTable();
        $c = new AdHocCommand('INSERT INTO `baithak_files` (`reference_number`, `file_name`, `extension`, `size`, `stored_name`, `uploaded_by`, `uploaded_at`) VALUES (@ref, @name, @ext, @size, @stored, @by, NOW())');
        foreach (['@ref' => $ref, '@name' => $name, '@ext' => $ext, '@size' => strlen($bytes), '@stored' => $stored, '@by' => mb_substr($by, 0, 100)] as $k => $v) {
            $c->AddParameter(new Parameter($k, $v));
        }
        ServiceLocator::GetDatabase()->Execute($c);
        BaithakWhatsApp::FileAdded($ref);
        BaithakDrive::Changed($ref);
        return null;
    }

    /** Sends the file to the browser and ends the request. */
    public static function Send(array $file): void
    {
        $path = self::Dir() . '/' . $file['stored_name'];
        if (!is_file($path)) {
            http_response_code(404);
            exit;
        }
        while (ob_get_level() > 0) {
            ob_end_clean();
        }
        $mime = self::MIME[$file['extension']] ?? 'application/octet-stream';
        header('Content-Type: ' . $mime);
        header('Content-Length: ' . filesize($path));
        header("Content-Disposition: inline; filename*=UTF-8''" . rawurlencode($file['file_name']));
        header('X-Content-Type-Options: nosniff');
        header("Content-Security-Policy: default-src 'none'; img-src 'self'; style-src 'unsafe-inline'; sandbox");
        header('Cache-Control: private, no-store');
        readfile($path);
        exit;
    }

    public static function Delete(array $file): void
    {
        $path = self::Dir() . '/' . $file['stored_name'];
        if (is_file($path)) {
            unlink($path);
        }
        $c = new AdHocCommand('DELETE FROM `baithak_files` WHERE `file_id` = @id');
        $c->AddParameter(new Parameter('@id', (int)$file['file_id']));
        ServiceLocator::GetDatabase()->Execute($c);
        BaithakDrive::Changed($file['reference_number']);
    }
}

class BaithakFilesResponse extends RestResponse
{
    public function __construct(public array $files = [])
    {
    }
}

class BaithakFilesWebService
{
    public function __construct(private readonly IRestServer $server)
    {
    }

    private function fail(string $message, int $code): void
    {
        $this->server->WriteResponse(new FailedResponse([$message]), $code);
    }

    private function bookingOk(string $ref): bool
    {
        if (!BaithakFiles::BookingExists($ref)) {
            $this->fail('This booking was not found.', RestResponse::NOT_FOUND_CODE);
            return false;
        }
        return true;
    }

    public function GetAll($referenceNumber)
    {
        if ($this->bookingOk($referenceNumber)) {
            $this->server->WriteResponse(new BaithakFilesResponse(BaithakFiles::ListFor($referenceNumber)));
        }
    }

    public function Add($referenceNumber)
    {
        if (!$this->bookingOk($referenceNumber)) {
            return;
        }
        // The file comes as a normal form upload (multipart/form-data, field "file").
        $upload = $_FILES['file'] ?? null;
        if (!is_array($upload) || ($upload['error'] ?? UPLOAD_ERR_NO_FILE) !== UPLOAD_ERR_OK) {
            $tooBig = in_array($upload['error'] ?? null, [UPLOAD_ERR_INI_SIZE, UPLOAD_ERR_FORM_SIZE], true);
            $this->fail($tooBig ? 'A file can be at most 10 MB.' : 'No file was received.', RestResponse::BAD_REQUEST_CODE);
            return;
        }
        if ($upload['size'] > BaithakFiles::MAX_BYTES) {
            $this->fail('A file can be at most 10 MB.', RestResponse::BAD_REQUEST_CODE);
            return;
        }
        $session = $this->server->GetSession();
        $by = trim($session->FirstName . ' ' . $session->LastName);
        $error = BaithakFiles::Add($referenceNumber, (string)$upload['name'], file_get_contents($upload['tmp_name']), $by);
        if ($error !== null) {
            $this->fail($error, RestResponse::BAD_REQUEST_CODE);
            return;
        }
        $this->server->WriteResponse(new BaithakFilesResponse(BaithakFiles::ListFor($referenceNumber)), RestResponse::CREATED_CODE);
    }

    public function Open($referenceNumber, $fileId)
    {
        $file = BaithakFiles::Find($referenceNumber, (int)$fileId);
        if ($file === null) {
            $this->fail('This file was not found.', RestResponse::NOT_FOUND_CODE);
            return;
        }
        BaithakFiles::Send($file);
    }

    public function Delete($referenceNumber, $fileId)
    {
        $session = $this->server->GetSession();
        if (!$session->IsAdmin || BaithakBookingRules::IsSupervisor($session)) {
            $this->fail('Only the admin can delete a file.', RestResponse::FORBIDDEN_CODE);
            return;
        }
        $file = BaithakFiles::Find($referenceNumber, (int)$fileId);
        if ($file === null) {
            $this->fail('This file was not found.', RestResponse::NOT_FOUND_CODE);
            return;
        }
        BaithakFiles::Delete($file);
        $this->server->WriteResponse(new BaithakFilesResponse(BaithakFiles::ListFor($referenceNumber)));
    }
}
