<?php

/**
 * Baithak: a one-way copy of the booking files to Google Drive. The folder link of a booking goes in its Google Sheet row.
 *
 * - "Baithak Booking Files" has one folder per booking. A file that is deleted in the app goes to the Drive trash.
 * - Adding or deleting a file leaves a mark in baithak-files/drive. Only Jobs/baithak_send_pending.php (cron) copies files,
 *   and it removes the mark only after Google has accepted every file of that booking.
 * - baithak-files/drive/.state.json remembers what is in Drive. Without it, the next run copies all files again.
 *
 * Settings are the 'drive' part of config/baithak_sheet.php: client_id, client_secret, refresh_token, share_with (list of emails).
 * The files belong to the Google account that gave the refresh token. A service account has no Drive storage of its own.
 */
class BaithakDrive
{
    private const ROOT = 'Baithak Booking Files';
    private const FOLDER = 'application/vnd.google-apps.folder';

    private static function Settings(): ?array
    {
        return BaithakSheet::Settings()['drive'] ?? null;
    }

    private static function Dir(): string
    {
        $dir = ROOT_DIR . 'baithak-files/drive/';
        if (!is_dir($dir)) {
            mkdir($dir, 0750, true);
        }
        return $dir;
    }

    /** Call after a file is added to a booking or deleted from it. */
    public static function Changed(string $ref): void
    {
        if (self::Settings() !== null) {
            self::Mark($ref);
        }
    }

    // The random text shows whether the files changed again while they were being copied.
    private static function Mark(string $ref): void
    {
        file_put_contents(self::Dir() . basename($ref), bin2hex(random_bytes(8)), LOCK_EX);
    }

    /** The link to the folder of a booking, or an empty text when it has no files in Drive. */
    public static function Link(string $ref): string
    {
        $booking = self::State()['bookings'][$ref] ?? null;
        return empty($booking['files']) ? '' : 'https://drive.google.com/drive/folders/' . $booking['folder'];
    }

    /** Copies the files of every marked booking. Returns how many bookings. */
    public static function Sync(): int
    {
        $settings = self::Settings();
        if ($settings === null) {
            return 0;
        }
        $lock = fopen(self::Dir() . '.lock', 'c');
        if (!flock($lock, LOCK_EX | LOCK_NB)) {
            return 0; // The earlier run is still copying.
        }
        try {
            if (!is_file(self::Dir() . '.state.json')) {
                foreach (BaithakFiles::BookingsWithFiles() as $ref) {
                    self::Mark($ref);
                }
                self::Save(['bookings' => []]);
            }
            $marks = glob(self::Dir() . '*') ?: [];
            if (!$marks) {
                return 0;
            }
            $token = BaithakSheet::Http('POST', $settings['token_url'] ?? 'https://oauth2.googleapis.com/token', ['Content-Type: application/x-www-form-urlencoded'], http_build_query([
                'grant_type' => 'refresh_token', 'client_id' => $settings['client_id'],
                'client_secret' => $settings['client_secret'], 'refresh_token' => $settings['refresh_token'],
            ]))['access_token'];
            $api = $settings['api'] ?? 'https://www.googleapis.com';
            $root = self::Root($api, $token, $settings['share_with'] ?? []);
            $done = 0;
            $errors = [];
            foreach ($marks as $mark) {
                $text = (string)file_get_contents($mark);
                $ref = basename($mark);
                try {
                    self::Copy($api, $token, $root, $ref);
                } catch (Throwable $e) {
                    $errors[] = "$ref: " . $e->getMessage(); // The mark stays, so the next run tries again.
                    continue;
                } finally {
                    BaithakSheet::Changed($ref);
                }
                if (@file_get_contents($mark) === $text) {
                    unlink($mark);
                }
                $done++;
            }
            if ($errors) {
                throw new RuntimeException(implode('; ', $errors));
            }
            return $done;
        } finally {
            flock($lock, LOCK_UN);
            fclose($lock);
        }
    }

    /** Makes the Drive folder of one booking the same as its files in the app. */
    private static function Copy(string $api, string $token, string $root, string $ref): void
    {
        $files = array_column(BaithakFiles::Attached($ref), null, 'id');
        $state = self::State();
        $booking = $state['bookings'][$ref] ?? null;
        if ($booking === null) {
            if (!$files) {
                return;
            }
            $name = trim(BaithakSheet::Customer($ref) . ' - ' . substr($ref, 0, 8), ' -');
            try {
                $booking = ['folder' => self::Create($api, $token, $name, $root), 'files' => []];
            } catch (RuntimeException $e) {
                if ($e->getCode() === 404) { // The main folder was deleted in Drive. The next run makes a new one.
                    unset($state['root'], $state['shared']);
                    self::Save($state);
                }
                throw $e;
            }
        }
        $save = static function () use (&$state, &$booking, $ref): void {
            $state['bookings'][$ref] = $booking;
            self::Save($state);
        };
        $save();
        foreach (array_diff_key($booking['files'], $files) as $id => $driveId) {
            try {
                self::Call('PATCH', "$api/drive/v3/files/$driveId?fields=id", $token, ['trashed' => true]);
            } catch (RuntimeException $e) {
                if ($e->getCode() !== 404) { // 404: someone already deleted it in Drive.
                    throw $e;
                }
            }
            unset($booking['files'][$id]);
            $save();
        }
        foreach (array_diff_key($files, $booking['files']) as $id => $file) {
            if (!is_file($file['path'])) {
                continue;
            }
            try {
                $booking['files'][$id] = self::Upload($api, $token, $booking['folder'], $file);
            } catch (RuntimeException $e) {
                if ($e->getCode() === 404) { // The folder was deleted in Drive. The next run makes a new one.
                    unset($state['bookings'][$ref]);
                    self::Save($state);
                }
                throw $e;
            }
            $save();
        }
    }

    private static function Root(string $api, string $token, array $shareWith): string
    {
        $state = self::State();
        if (!isset($state['root'])) {
            $state['root'] = self::Create($api, $token, self::ROOT, null);
            self::Save($state);
        }
        foreach (array_diff($shareWith, $state['shared'] ?? []) as $email) {
            self::Call('POST', "$api/drive/v3/files/{$state['root']}/permissions?sendNotificationEmail=false", $token, ['type' => 'user', 'role' => 'reader', 'emailAddress' => $email]);
            $state['shared'][] = $email;
            self::Save($state);
        }
        return $state['root'];
    }

    private static function Create(string $api, string $token, string $name, ?string $parent): string
    {
        $body = ['name' => $name, 'mimeType' => self::FOLDER] + ($parent === null ? [] : ['parents' => [$parent]]);
        return self::Call('POST', "$api/drive/v3/files?fields=id", $token, $body)['id'];
    }

    private static function Upload(string $api, string $token, string $folder, array $file): string
    {
        $edge = bin2hex(random_bytes(16));
        $about = json_encode(['name' => $file['name'], 'parents' => [$folder]], JSON_THROW_ON_ERROR | JSON_INVALID_UTF8_SUBSTITUTE);
        $body = "--$edge\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n$about\r\n--$edge\r\nContent-Type: {$file['mime']}\r\n\r\n"
            . file_get_contents($file['path']) . "\r\n--$edge--";
        return BaithakSheet::Http('POST', "$api/upload/drive/v3/files?uploadType=multipart&fields=id", ["Authorization: Bearer $token", "Content-Type: multipart/related; boundary=$edge"], $body, 180)['id'];
    }

    private static function Call(string $method, string $url, string $token, array $body): array
    {
        return BaithakSheet::Http($method, $url, ["Authorization: Bearer $token", 'Content-Type: application/json'], json_encode($body, JSON_THROW_ON_ERROR | JSON_INVALID_UTF8_SUBSTITUTE));
    }

    private static function State(): array
    {
        $file = self::Dir() . '.state.json';
        return is_file($file) ? json_decode(file_get_contents($file), true, 512, JSON_THROW_ON_ERROR) : [];
    }

    // Written to a second file first, so that a stopped run never leaves half a file.
    private static function Save(array $state): void
    {
        $file = self::Dir() . '.state.json';
        if (file_put_contents("$file.new", json_encode($state, JSON_THROW_ON_ERROR)) === false || !rename("$file.new", $file)) {
            throw new RuntimeException('The Drive state could not be saved.');
        }
    }
}
