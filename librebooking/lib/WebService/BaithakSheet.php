<?php

/**
 * Baithak: a one-way copy of every booking to a Google Sheet, for reading only. BaithakDrive copies the files.
 *
 * - One row per booking. Column A is the booking ID (reservation_instances.reference_number, which never changes).
 *   The row is looked up by this ID on every write, so sorting the sheet or adding rows does not mix up bookings.
 * - Every create, edit, payment and cancel leaves a mark in baithak-files/sheet. The mark is removed only after
 *   Google has accepted the row. Jobs/baithak_send_pending.php (cron) tries the marks that are left.
 * - The first run writes the heading row and all current bookings. To do this again, delete baithak-files/sheet/.ready.
 *
 * Settings are in config/baithak_sheet.php on the server (never in git): sheet_id, client_email, private_key.
 * Without that file nothing is copied. A failure never blocks a booking.
 */
class BaithakSheet
{
    private const TAB = 'Bookings';
    private const HEAD = [
        'Booking ID', 'Status', 'Event date', 'Time', 'Hall', 'Customer', 'Mobile', 'Other mobiles', 'Event type', 'Guests',
        'Hall amount', 'DJ amount', 'Decoration amount', 'Total amount', 'Advance', 'Pending', 'Payment details', 'Hold until',
        'Customer Notes', 'Internal/Private notes', 'Created by', 'Created on', 'Last edit by', 'Last edit on', 'Last edit reason', 'Edits', 'Files',
        'Pricing mode', 'Per plate cost',
    ];
    /** Columns (from 0) that hold a date, and a date with a time. */
    private const DATES = [2, 17];
    private const STAMPS = [21, 23];

    private static bool $marked = false;

    public static function Settings(): ?array
    {
        $file = ROOT_DIR . 'config/baithak_sheet.php';
        return is_file($file) ? require $file : null;
    }

    private static function Dir(): string
    {
        $dir = ROOT_DIR . 'baithak-files/sheet/';
        if (!is_dir($dir)) {
            mkdir($dir, 0750, true);
        }
        return $dir;
    }

    /** Call after a booking is created, changed or cancelled. */
    public static function Changed(string $ref): void
    {
        if (self::Settings() !== null) {
            self::Mark($ref);
            self::$marked = true;
        }
    }

    // The random text shows whether the booking changed again while its row was being written.
    private static function Mark(string $ref): void
    {
        file_put_contents(self::Dir() . basename($ref), bin2hex(random_bytes(8)), LOCK_EX);
    }

    /** Copies the change of this request. Runs after the response has gone out. */
    public static function SyncChanged(): void
    {
        if (!self::$marked) {
            return;
        }
        self::$marked = false;
        if (function_exists('litespeed_finish_request')) {
            litespeed_finish_request();
        } elseif (function_exists('fastcgi_finish_request')) {
            fastcgi_finish_request();
        }
        ignore_user_abort(true);
        set_time_limit(180);
        try {
            self::Sync();
        } catch (Throwable $e) {
            error_log('Baithak sheet: ' . $e->getMessage()); // The mark is still there, so cron tries again.
        }
    }

    /** Writes every marked booking to the sheet. Returns how many. */
    public static function Sync(): int
    {
        $settings = self::Settings();
        if ($settings === null) {
            return 0;
        }
        // One writer at a time. Two writers could each add a row for the same new booking.
        $lock = fopen(self::Dir() . '.lock', 'c');
        flock($lock, LOCK_EX);
        try {
            $api = ($settings['api'] ?? 'https://sheets.googleapis.com/v4/spreadsheets') . '/' . $settings['sheet_id'];
            $ready = is_file(self::Dir() . '.ready');
            $marks = self::Marks();
            if ($ready && !$marks) {
                return 0;
            }
            $token = self::Token($settings);
            if (!$ready) {
                self::Prepare($api, $token);
                foreach (self::Rows('SELECT i.reference_number FROM `reservation_instances` i JOIN `reservation_series` s ON s.series_id = i.series_id WHERE s.status_id IN (1, 3) ORDER BY i.start_date', []) as $r) {
                    self::Mark($r['reference_number']);
                }
                touch(self::Dir() . '.ready');
                $marks = self::Marks();
            }
            self::Write($api, $token, array_keys($marks));
            foreach ($marks as $ref => $text) {
                $file = self::Dir() . $ref;
                if (@file_get_contents($file) === $text) {
                    unlink($file);
                }
            }
            return count($marks);
        } finally {
            flock($lock, LOCK_UN);
            fclose($lock);
        }
    }

    /** The waiting bookings, as [booking ID => text of the mark]. */
    private static function Marks(): array
    {
        $marks = [];
        foreach (glob(self::Dir() . '*') ?: [] as $file) {
            $marks[basename($file)] = (string)file_get_contents($file);
        }
        return $marks;
    }

    private static function Write(string $api, string $token, array $refs): void
    {
        $ids = array_column(self::Call('GET', "$api/values/" . self::TAB . '!A:A', $token)['values'] ?? [], 0);
        $last = self::Column(count(self::HEAD) - 1);
        $updates = $new = [];
        foreach ($refs as $ref) {
            $row = self::Row((string)$ref);
            $at = array_search((string)$ref, $ids, true);
            if ($at === false) {
                if ($row !== null) {
                    $new[] = $row;
                }
                continue;
            }
            $n = $at + 1;
            // A cancelled booking keeps its details. Only its status changes.
            $updates[] = $row === null
                ? ['range' => self::TAB . "!B$n", 'values' => [['Cancelled']]]
                : ['range' => self::TAB . "!A$n:$last$n", 'values' => [$row]];
        }
        if ($updates) {
            self::Call('POST', "$api/values:batchUpdate", $token, ['valueInputOption' => 'RAW', 'data' => $updates]);
        }
        if ($new) {
            usort($new, static fn(array $x, array $y): int => $x[2] <=> $y[2]); // by event date
            self::Call('POST', "$api/values/" . self::TAB . '!A1:append?valueInputOption=RAW&insertDataOption=OVERWRITE', $token, ['values' => $new]);
            // The empty rows can lose their date format, and then dates show as numbers. So set it after every new row.
            $tabs = array_column(self::Call('GET', "$api?fields=sheets.properties", $token)['sheets'], 'properties');
            self::Call('POST', "$api:batchUpdate", $token, ['requests' => self::DateFormats(array_column($tabs, 'sheetId', 'title')[self::TAB])]);
        }
    }

    /** The cells of one booking, or null when it is cancelled. */
    private static function Row(string $ref): ?array
    {
        $r = self::Rows(
            'SELECT s.description, s.title, i.start_date, i.end_date, r.name AS hall, u.fname, u.lname
             FROM `reservation_instances` i JOIN `reservation_series` s ON s.series_id = i.series_id
             JOIN `reservation_resources` rr ON rr.series_id = s.series_id
             JOIN `resources` r ON r.resource_id = rr.resource_id
             LEFT JOIN `users` u ON u.user_id = s.owner_id
             WHERE i.reference_number = @ref AND s.status_id IN (1, 3) LIMIT 1',
            ['@ref' => $ref]
        )[0] ?? null;
        if ($r === null) {
            return null;
        }
        [$paymentLines, $editLines, $other, $advance] = BaithakBookingRules::Parse($r['description']);
        $f = [];
        foreach ($other as $line) {
            [$key, $value] = array_pad(explode(':', $line, 2), 2, '');
            $f[trim($key)] = trim($value);
        }
        $parts = static fn(string $line, int $n): array => array_pad(array_map('trim', explode('|', $line, $n)), $n, '');
        $addOn = static function (string $key) use ($f, $parts): int {
            [$word, $price] = $parts($f[$key] ?? '', 2);
            return $word === 'Yes' ? (int)$price : 0;
        };
        $payments = [];
        foreach ($paymentLines as $line) {
            [$date, $amount, $by, $mode] = $parts(substr($line, 8), 4);
            $payments[] = implode(', ', array_filter([self::Day($date), $amount, $mode, $by === '' ? '' : "received by $by"]));
        }
        [$createdOn, $createdBy] = $parts($f['Created'] ?? '', 2);
        [$editOn, $editBy, $reason] = $parts($editLines ? substr(end($editLines), 5) : '', 3);
        $local = new DateTimeZone('Asia/Kolkata');
        $start = (new DateTime($r['start_date'], new DateTimeZone('UTC')))->setTimezone($local);
        $end = (new DateTime($r['end_date'], new DateTimeZone('UTC')))->setTimezone($local);
        $amount = (int)($f['Amount'] ?? 0);
        $dj = $addOn('DJ');
        $decoration = $addOn('Decoration');
        $total = $amount + $dj + $decoration;
        $undecided = ($f['Pricing mode'] ?? '') === 'Ala Carte';
        $shown = static fn(string $key, int $price): int|string => $price ?: BaithakWhatsApp::AddOnText($key, $f[$key] ?? '', $price);
        $row = [
            $ref, $advance > 0 ? 'Confirmed' : 'Tentative', self::Serial($start->format('Y-m-d')),
            $start->format('g:i A') . ' to ' . $end->format('g:i A'), $r['hall'], ($f['Customer'] ?? '') ?: $r['title'],
            $f['Phone'] ?? '', $f['Other phones'] ?? '', $f['Event'] ?? '', (int)($f['Guests'] ?? 0),
            $undecided ? 'Not Decided' : $amount, $shown('DJ', $dj), $shown('Decoration', $decoration), $undecided ? 'Not Decided' : $total,
            $advance, $advance > 0 ? ($undecided ? 'Not Decided' : max($total - $advance, 0)) : 0,
            implode("\n", $payments), self::Serial($f['Hold until'] ?? ''),
            str_replace(' / ', "\n", $f['Notes'] ?? ''), str_replace(' / ', "\n", $f['Private notes'] ?? ''),
            $createdBy ?: trim($r['fname'] . ' ' . $r['lname']), self::Serial($createdOn),
            $editBy, self::Serial($editOn), $reason, count($editLines), BaithakDrive::Link($ref),
            $f['Pricing mode'] ?? '', (int)($f['Per plate cost'] ?? 0) ?: '',
        ];
        // Google refuses a cell above 50,000 characters.
        return array_map(static fn($v) => is_string($v) ? mb_substr($v, 0, 49000) : $v, $row);
    }

    public static function Customer(string $ref): string
    {
        return (string)(self::Row($ref)[5] ?? '');
    }

    private static function Day(string $date): string
    {
        $d = DateTime::createFromFormat('!Y-m-d', $date);
        return $d ? $d->format('d M y') : $date;
    }

    /** "2026-12-25" or "2026-12-25 14:30" as the number that a sheet shows as a date, so that dates sort correctly. */
    private static function Serial(string $stamp): float|int|string
    {
        $d = DateTime::createFromFormat(strlen($stamp) > 10 ? '!Y-m-d H:i' : '!Y-m-d', $stamp, new DateTimeZone('UTC'));
        if (!$d) {
            return $stamp;
        }
        $days = $d->getTimestamp() / 86400 + 25569;
        return floor($days) === (float)$days ? (int)$days : $days;
    }

    private static function Column(int $i): string
    {
        return $i < 26 ? chr(65 + $i) : self::Column(intdiv($i, 26) - 1) . chr(65 + $i % 26);
    }

    /** @return array[] the requests that show the date columns as DD MMM YY, for every row below the heading */
    private static function DateFormats(int $id): array
    {
        $requests = [];
        $format = static fn(int $col, string $type, string $pattern): array => ['repeatCell' => [
            'range' => ['sheetId' => $id, 'startRowIndex' => 1, 'startColumnIndex' => $col, 'endColumnIndex' => $col + 1],
            'cell' => ['userEnteredFormat' => ['numberFormat' => ['type' => $type, 'pattern' => $pattern]]],
            'fields' => 'userEnteredFormat.numberFormat',
        ]];
        foreach (self::DATES as $c) {
            $requests[] = $format($c, 'DATE', 'dd mmm yy');
        }
        foreach (self::STAMPS as $c) {
            $requests[] = $format($c, 'DATE_TIME', 'dd mmm yy, h:mm am/pm');
        }
        return $requests;
    }

    /** The tab, its heading row and the formats. Rows that are already there stay. */
    private static function Prepare(string $api, string $token): void
    {
        $tabs = array_column(self::Call('GET', "$api?fields=sheets.properties", $token)['sheets'], 'properties');
        $id = null;
        foreach ($tabs as $t) {
            $id = $t['title'] === self::TAB ? $t['sheetId'] : $id;
        }
        $requests = [];
        if ($id === null) {
            $id = $tabs[0]['sheetId'];
            $requests[] = ['updateSheetProperties' => ['properties' => ['sheetId' => $id, 'title' => self::TAB], 'fields' => 'title']];
        }
        $columns = max(count(self::HEAD), ...array_map(static fn(array $t): int => $t['sheetId'] === $id ? $t['gridProperties']['columnCount'] : 0, $tabs));
        $grid = ['sheetId' => $id, 'gridProperties' => ['frozenRowCount' => 1, 'columnCount' => $columns]];
        $requests[] = ['updateSheetProperties' => ['properties' => $grid, 'fields' => 'gridProperties(frozenRowCount,columnCount)']];
        array_push($requests, ...self::DateFormats($id));
        $requests[] = ['repeatCell' => [
            'range' => ['sheetId' => $id, 'startRowIndex' => 0, 'endRowIndex' => 1],
            'cell' => ['userEnteredFormat' => ['textFormat' => ['bold' => true]]], 'fields' => 'userEnteredFormat.textFormat.bold',
        ]];
        // Google warns before anyone changes the ID column or the heading row by hand.
        foreach ([['endColumnIndex' => 1], ['endRowIndex' => 1]] as $part) {
            $requests[] = ['addProtectedRange' => ['protectedRange' => ['range' => ['sheetId' => $id] + $part, 'warningOnly' => true]]];
        }
        self::Call('POST', "$api:batchUpdate", $token, ['requests' => $requests]);
        self::Call('POST', "$api/values:batchUpdate", $token, ['valueInputOption' => 'RAW', 'data' => [['range' => self::TAB . '!A1', 'values' => [self::HEAD]]]]);
    }

    /** A one-hour access token for the service account. */
    private static function Token(array $settings): string
    {
        $url = $settings['token_url'] ?? 'https://oauth2.googleapis.com/token';
        $enc = static fn(string $s): string => rtrim(strtr(base64_encode($s), '+/', '-_'), '=');
        $claims = ['iss' => $settings['client_email'], 'scope' => 'https://www.googleapis.com/auth/spreadsheets', 'aud' => $url, 'iat' => time(), 'exp' => time() + 3600];
        $jwt = $enc(json_encode(['alg' => 'RS256', 'typ' => 'JWT'])) . '.' . $enc(json_encode($claims));
        if (!openssl_sign($jwt, $signature, $settings['private_key'], OPENSSL_ALGO_SHA256)) {
            throw new RuntimeException('The Google key could not be used.');
        }
        $body = http_build_query(['grant_type' => 'urn:ietf:params:oauth:grant-type:jwt-bearer', 'assertion' => $jwt . '.' . $enc($signature)]);
        return self::Http('POST', $url, ['Content-Type: application/x-www-form-urlencoded'], $body)['access_token'];
    }

    private static function Call(string $method, string $url, string $token, ?array $body = null): array
    {
        $json = $body === null ? null : json_encode($body, JSON_THROW_ON_ERROR | JSON_INVALID_UTF8_SUBSTITUTE);
        return self::Http($method, $url, ["Authorization: Bearer $token", 'Content-Type: application/json'], $json);
    }

    public static function Http(string $method, string $url, array $headers, ?string $body, int $timeout = 30): array
    {
        $ch = curl_init($url);
        curl_setopt_array($ch, [
            CURLOPT_CUSTOMREQUEST => $method, CURLOPT_HTTPHEADER => $headers,
            CURLOPT_RETURNTRANSFER => true, CURLOPT_CONNECTTIMEOUT => 10, CURLOPT_TIMEOUT => $timeout,
        ]);
        if ($body !== null) {
            curl_setopt($ch, CURLOPT_POSTFIELDS, $body);
        }
        $raw = curl_exec($ch);
        if ($raw === false) {
            throw new RuntimeException('Google: ' . curl_error($ch));
        }
        $code = curl_getinfo($ch, CURLINFO_RESPONSE_CODE);
        $data = json_decode($raw, true);
        if ($code >= 300 || !is_array($data)) {
            throw new RuntimeException("Google: HTTP $code " . (is_array($data['error'] ?? null) ? $data['error']['message'] ?? '' : $data['error_description'] ?? ''), $code);
        }
        return $data;
    }

    private static function Rows(string $sql, array $params): array
    {
        $c = new AdHocCommand($sql);
        foreach ($params as $k => $v) {
            $c->AddParameter(new Parameter($k, $v));
        }
        $reader = ServiceLocator::GetDatabase()->Query($c);
        $rows = [];
        while ($row = $reader->GetRow()) {
            $rows[] = $row;
        }
        $reader->Free();
        return $rows;
    }
}
